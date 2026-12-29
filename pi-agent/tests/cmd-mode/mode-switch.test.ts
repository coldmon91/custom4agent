import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { trackAutomaticSelection } from "../../packages/pi-model-thinking-selector/src/automatic-selection.ts";
import { createConfigStore } from "../../extensions/cmd-mode/config-store.ts";
import { WORKER_MODEL_STATUS } from "../../extensions/cmd-mode/status-key.ts";
import { WORKER_ENV } from "../../extensions/cmd-mode/delegation.ts";
import toolModeCycle, { normalizeMode } from "../../extensions/tool-mode-cycle.ts";
import { FAKE_WORKER, ORDER } from "./helpers.ts";

type Handler = (event: Record<string, unknown>, ctx: unknown) => Promise<any>;
interface Tool {
  execute(id: string, params: unknown, signal: AbortSignal | undefined, onUpdate: undefined, ctx: unknown): Promise<any>;
}
interface Entry { type: string; customType?: string; data?: any; message?: unknown }

const { commander, worker } = createConfigStore().load();
const COMMANDER = `${commander.provider}/${commander.id}`;
const WORKER = `${worker.provider}/${worker.id}`;
const WORKING_TOOLS = ["read", "bash", "edit", "write", "extra"];
const originalScript = process.argv[1];
const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
let agentDir = "";

// The launcher re-runs the current script, so this makes dispatches start the fake worker.
beforeEach(() => {
  process.argv[1] = FAKE_WORKER;
  agentDir = mkdtempSync(join(tmpdir(), "cmd-agent-"));
  process.env.PI_CODING_AGENT_DIR = agentDir;
});
afterEach(() => {
  process.argv[1] = originalScript;
  delete process.env[WORKER_ENV];
  if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
  rmSync(agentDir, { recursive: true, force: true });
});

function harness({ hasUI = true, flag = "", unavailable = [] as string[], branch = [] as Entry[], model = "test/start", sessionId = "main" } = {}) {
  const handlers = new Map<string, Handler>();
  const commands = new Map<string, { handler(args: string, ctx: unknown): Promise<void> }>();
  const tools = new Map<string, Tool>();
  const notices: string[] = [];
  const statuses = new Map<string, string | undefined>();
  const choices: Array<string | undefined> = [];
  let cycle: ((ctx: unknown) => Promise<void>) | undefined;
  let activeTools = [...WORKING_TOOLS];
  let thinking = "low";
  const events = new EventEmitter();
  const isAutomatic = trackAutomaticSelection(events as never);
  /** Whether each selection event looked automatic to the extension that remembers models. */
  const automatic: boolean[] = [];

  const toModel = (name: string) => {
    const [provider, ...id] = name.split("/");
    return { provider, id: id.join("/") };
  };
  const nameOf = (value: { provider: string; id: string }) => `${value.provider}/${value.id}`;
  const ctx = {
    cwd: process.cwd(),
    hasUI,
    model: toModel(model),
    isProjectTrusted: () => false,
    modelRegistry: {
      find: (provider: string, id: string) => ({ provider, id }),
      hasConfiguredAuth: (candidate: { provider: string; id: string }) => !unavailable.includes(nameOf(candidate)),
    },
    sessionManager: { getBranch: () => branch, getSessionId: () => sessionId },
    ui: {
      theme: { fg: (_color: string, text: string) => text },
      setStatus: (key: string, text: string | undefined) => { statuses.set(key, text); },
      notify: (text: string) => notices.push(text),
      select: async () => choices.shift(),
    },
  };

  toolModeCycle({
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    registerFlag() {},
    getFlag: () => flag,
    registerCommand: (name: string, command: never) => commands.set(name, command),
    registerShortcut: (_key: string, shortcut: { handler: typeof cycle }) => { cycle = shortcut.handler; },
    registerTool: (tool: Tool & { name: string }) => tools.set(tool.name, tool),
    appendEntry: (customType: string, data: unknown) => branch.push({ type: "custom", customType, data }),
    getActiveTools: () => activeTools,
    setActiveTools: (names: string[]) => { activeTools = names; },
    events,
    setModel: async (next: { provider: string; id: string }) => {
      ctx.model = next;
      automatic.push(isAutomatic());
      return true;
    },
    getThinkingLevel: () => thinking,
    setThinkingLevel: (level: string) => {
      thinking = level;
      // pi runs these handlers without waiting for them.
      void Promise.resolve().then(() => automatic.push(isAutomatic()));
    },
    exec: async () => ({ code: 0, stdout: "", stderr: "" }),
  } as never);

  return {
    workerStatus: () => statuses.get(WORKER_MODEL_STATUS),
    ctx, isAutomatic, automatic, branch, notices, choices, commands, tools,
    start: () => handlers.get("session_start")!({}, ctx),
    navigate: () => handlers.get("session_tree")!({}, ctx),
    emit: (name: string, event = {}) => handlers.get(name)!(event, ctx),
    command: (name: string, args = "") => commands.get(name)!.handler(args, ctx),
    cycle: () => cycle!(ctx),
    execute: (name: string, params: unknown = ORDER, signal?: AbortSignal) =>
      tools.get(name)!.execute("1", params, signal, undefined, ctx),
    isBlocked: async (toolName: string, input = {}) =>
      (await handlers.get("tool_call")!({ toolName, input }, ctx))?.block === true,
    mode: () => branch.findLast((entry) => entry.customType === "tool-mode")?.data.mode,
    selection: () => `${nameOf(ctx.model)}:${thinking}`,
    activeTools: () => activeTools,
  };
}

async function inCmdMode(options = {}) {
  const session = harness(options);
  await session.start();
  await session.command("cmd");
  assert.equal(session.mode(), "cmd");
  return session;
}

test("cmd mode swaps in the commander model and tools, and leaving restores both", async () => {
  const session = await inCmdMode();
  assert.equal(session.selection(), `${COMMANDER}:${commander.thinking}`);
  assert.ok(session.activeTools().includes("cmd_dispatch"));
  assert.ok(!session.activeTools().includes("edit"));

  await session.command("read");
  await session.command("auto");
  assert.equal(session.selection(), "test/start:low");
  assert.deepEqual(session.activeTools(), WORKING_TOOLS);
});

test("the mode's own model switches are never remembered as the user's choice", async () => {
  const session = await inCmdMode();
  assert.equal(session.isAutomatic(), false, "a switch the user makes inside cmd mode must be remembered");
  await session.command("auto");
  assert.deepEqual(session.automatic, [true, true, true, true]);
  assert.equal(session.isAutomatic(), false);
});

test("the status names the worker model only while cmd mode is on", async () => {
  const session = await inCmdMode();
  assert.equal(session.workerStatus(), worker.id);
  await session.command("auto");
  assert.equal(session.workerStatus(), undefined);
});

test("a model the user picked inside cmd mode survives leaving it", async () => {
  const session = await inCmdMode();
  session.ctx.model = { provider: "test", id: "picked" };
  await session.command("auto");
  assert.match(session.selection(), /^test\/picked:/);
});

test("cmd mode stays off when a model is unavailable or nobody can approve a plan", async () => {
  for (const options of [{ unavailable: [WORKER] }, { unavailable: [COMMANDER] }]) {
    const session = harness(options);
    await session.start();
    await session.command("cmd");
    assert.equal(session.mode(), undefined);
    assert.equal(session.selection(), "test/start:low");
    assert.match(session.notices.at(-1)!, /cmd mode is unavailable: .* has no credentials/);
  }

  const headless = harness({ hasUI: false, flag: "cmd" });
  await headless.start();
  assert.deepEqual(headless.activeTools(), ["read", "grep", "find", "ls"]);
  assert.ok(await headless.isBlocked("write"));
});

test("rapid cycling visits every mode in order and skips an unavailable cmd mode", async () => {
  const session = harness();
  await session.start();
  await Promise.all([session.cycle(), session.cycle(), session.cycle(), session.cycle()]);
  assert.deepEqual(session.branch.map((entry) => entry.data.mode), ["write", "read", "cmd", "auto"]);
  assert.equal(session.selection(), "test/start:low");

  const limited = harness({ unavailable: [WORKER] });
  await limited.start();
  for (let step = 0; step < 3; step++) await limited.cycle();
  assert.equal(limited.mode(), "auto");
});

test("the commander can look but not change", async () => {
  const session = await inCmdMode();
  for (const command of ["git diff", "rg TODO src | head"]) {
    assert.equal(await session.isBlocked("bash", { command }), false, command);
  }
  for (const command of ["touch a", "echo hi > a", "git commit -m x", "node build.js"]) {
    assert.equal(await session.isBlocked("bash", { command }), true, command);
  }
  for (const tool of ["read", "ask_user", "cmd_plan"]) assert.equal(await session.isBlocked(tool), false, tool);
  for (const tool of ["edit", "write", "powershell", "codemode"]) assert.equal(await session.isBlocked(tool), true, tool);
});

test("an order needs an approved plan, and a new request needs a new approval", async () => {
  const session = await inCmdMode();
  await assert.rejects(session.execute("cmd_dispatch"), /not approved a plan/);

  session.choices.push("Cancel");
  assert.equal((await session.execute("cmd_plan")).terminate, true);
  await assert.rejects(session.execute("cmd_dispatch"), /not approved a plan/);

  session.choices.push("Approve plan");
  await session.execute("cmd_plan");
  await assert.rejects(session.execute("cmd_dispatch", { ...ORDER, goal: "Fix login" }), /goal: Fix login/);

  await session.emit("before_agent_start", { messageType: "user", systemPrompt: "base" });
  await assert.rejects(session.execute("cmd_dispatch"), /not approved a plan/);
});

async function approvePlan(session: ReturnType<typeof harness>) {
  session.choices.push("Approve plan");
  await session.execute("cmd_plan");
}

const continueOrder = { ...ORDER, worker: "continue" };

test("orders run on a worker that can be continued", async () => {
  const session = await inCmdMode({
    branch: [{ type: "message", message: { role: "user", content: "재시도를 늘려줘" } }],
  });
  session.choices.push("Approve plan");
  await session.execute("cmd_plan");
  await assert.rejects(session.execute("cmd_dispatch", { ...ORDER, worker: "continue" }), /no worker to continue/);

  const first = await session.execute("cmd_dispatch");
  assert.equal(first.isError, false);
  assert.equal(first.usage.cost.total, 0.5);
  assert.match(first.content[0].text, /order 1 for \["재시도를 늘려줘"\]/);

  const second = await session.execute("cmd_dispatch", { ...ORDER, worker: "continue" });
  assert.match(second.content[0].text, /order 2/);
  await session.emit("agent_settled");
});

test("a later request continues the same conversation after the worker process ended", async () => {
  const session = await inCmdMode();
  await approvePlan(session);
  await session.execute("cmd_dispatch");
  // Not awaited: the next order has to wait for the old process by itself.
  const settled = session.emit("agent_settled");
  assert.match((await session.execute("cmd_dispatch", continueOrder)).content[0].text, /order 2/);
  await settled;

  await session.emit("session_shutdown");
  const resumed = harness({ branch: session.branch, model: COMMANDER });
  await resumed.start();
  await approvePlan(resumed);
  assert.match((await resumed.execute("cmd_dispatch", continueOrder)).content[0].text, /order 3/);
  assert.match((await resumed.execute("cmd_dispatch")).content[0].text, /order 1/, "a new worker starts empty");
  await resumed.emit("session_shutdown");
});

test("a cancelled order can be continued", async () => {
  const session = await inCmdMode();
  await approvePlan(session);
  const controller = new AbortController();
  const order = session.execute("cmd_dispatch", { ...ORDER, context: ["SILENT"] }, controller.signal);
  await new Promise((resolve) => setTimeout(resolve, 300));
  controller.abort();
  assert.equal((await order).isError, true);
  assert.match((await session.execute("cmd_dispatch", continueOrder)).content[0].text, /order 2/);
  await session.emit("session_shutdown");
});

test("another model or a forked session cannot continue the worker", async () => {
  const session = await inCmdMode();
  await approvePlan(session);
  await session.execute("cmd_dispatch");
  await session.emit("session_shutdown");

  const fork = harness({ branch: [...session.branch], model: COMMANDER, sessionId: "fork" });
  await fork.start();
  await approvePlan(fork);
  await assert.rejects(fork.execute("cmd_dispatch", continueOrder), /no worker to continue/);

  session.branch.findLast((entry) => entry.customType === "cmd-worker")!.data.modelId = "earlier-model";
  await assert.rejects(session.execute("cmd_dispatch", continueOrder), /worker model has changed/);
});

test("starting a worker removes only conversations past their retention", async () => {
  const root = join(agentDir, "cmd-workers");
  const DAY_MS = 24 * 60 * 60 * 1000;
  const write = (session: string, name: string, ageDays: number) => {
    mkdirSync(join(root, session), { recursive: true });
    const file = join(root, session, name);
    writeFileSync(file, "1");
    const time = new Date(Date.now() - ageDays * DAY_MS);
    utimesSync(file, time, time);
  };
  write("expired", "old.jsonl", 15);
  write("mixed", "old.jsonl", 15);
  write("mixed", "recent.jsonl", 13);
  write("foreign", "notes.txt", 15);

  const session = await inCmdMode();
  await approvePlan(session);
  await session.execute("cmd_dispatch");
  await session.emit("session_shutdown");
  assert.equal(existsSync(join(root, "expired")), false);
  assert.deepEqual(readdirSync(join(root, "mixed")), ["recent.jsonl"]);
  assert.deepEqual(readdirSync(join(root, "foreign")), ["notes.txt"]);
  assert.equal(readdirSync(join(root, "main")).length, 1);
});

test("leaving cmd mode during an order stops the worker and reports the order as unfinished", async () => {
  const session = await inCmdMode();
  session.choices.push("Approve plan");
  await session.execute("cmd_plan");
  const order = session.execute("cmd_dispatch", { ...ORDER, context: ["SILENT"] });
  await new Promise((resolve) => setTimeout(resolve, 300));
  await session.command("auto");
  const result = await order;
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /worker was stopped[\s\S]*inspect the working tree/);
  await assert.rejects(session.execute("cmd_dispatch"), /cmd mode is off/);
});

test("a resumed session keeps its model and still knows the way back", async () => {
  const first = await inCmdMode();
  const resumed = harness({ branch: first.branch, model: COMMANDER });
  await resumed.start();
  assert.ok(resumed.activeTools().includes("cmd_plan"));
  await resumed.command("auto");
  assert.equal(resumed.selection(), "test/start:low");
  assert.deepEqual(resumed.activeTools(), WORKING_TOOLS);
});

test("moving to a point before cmd mode restores the model and tools", async () => {
  const session = await inCmdMode();
  session.branch.length = 0;
  await session.navigate();
  assert.equal(session.selection(), "test/start:low");
  assert.deepEqual(session.activeTools(), WORKING_TOOLS);
});

test("a worker cannot enter cmd mode or start workers", async () => {
  process.env[WORKER_ENV] = "1";
  const session = harness({ flag: "auto" });
  await session.start();
  await session.command("cmd");
  assert.equal(session.mode(), undefined);
  assert.equal(session.tools.size, 0);
  const { systemPrompt } = await session.emit("before_agent_start", { messageType: "user", systemPrompt: "base" });
  assert.match(systemPrompt, /^base[\s\S]*\[AUTO MODE\][\s\S]*\[CMD WORKER\]/);
});

test("old sessions saved as plan still open in read mode", () => {
  assert.equal(normalizeMode({ mode: "plan" }), "read");
  assert.equal(normalizeMode({ version: 2, mode: "cmd" }), "cmd");
});
