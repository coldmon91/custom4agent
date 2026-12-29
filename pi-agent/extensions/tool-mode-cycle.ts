import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type AutoModeGate, createAutoModeGate } from "./auto-mode-gate/gate.ts";
import { formatApprovalPrompt, requestApproval } from "./auto-mode-gate/approval-prompt.ts";
import { chooseRoleModels } from "./cmd-mode/choose-models.ts";
import { type CmdMode, createCmdMode, type EnterOptions } from "./cmd-mode/cmd-mode.ts";
import type { RoleModel } from "./cmd-mode/config.ts";
import { isWorkerProcess, receiveUserRequests } from "./cmd-mode/delegation.ts";
import { COMMANDER_PROMPT, WORKER_PROMPT } from "./cmd-mode/prompts.ts";
import { WORKER_MODEL_STATUS } from "./cmd-mode/status-key.ts";
import { ASK_USER_TOOL, CMD_TOOLS } from "./cmd-mode/tool-names.ts";

type ToolMode = "read" | "write" | "auto" | "cmd";

type PersistedMode = ToolMode | "plan" | "readonly";

/**
 * Bumped when `auto` gained the permission gate. Version 1 records called the
 * ungated shell-preferring mode "auto"; that mode is now "write", so an old
 * record must not be restored as a gated session.
 */
const STATE_VERSION = 2;

interface ToolModeState {
  version?: number;
  mode: PersistedMode;
  autoTools?: string[];
  /** In cmd mode, the model selection to go back to on leaving it. */
  returnTo?: RoleModel;
}

const READ_TOOLS = ["read", "grep", "find", "ls"];
const DEFAULT_AUTO_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];
const COMMANDER_TOOLS = [...READ_TOOLS, ASK_USER_TOOL, ...CMD_TOOLS];
/** The shell the gate can tell read-only commands apart for. */
const COMMANDER_SHELL = "bash";
const MODE_ORDER: ToolMode[] = ["auto", "write", "read", "cmd"];
const MODE_USAGE = "auto|write|read|cmd";
const DEFAULT_MODE: ToolMode = "auto";
// Shell tools in preference order; the first active one drives the shell prompt.
const SHELL_TOOLS = ["bash", "powershell"];

const READ_MODE_PROMPT = [
  "[READ MODE]",
  "Use only read-only investigation. Do not propose or attempt file changes in this mode.",
  "If edits are needed, explain them without applying them.",
].join("\n");

const AUTO_MODE_GATE_PROMPT = [
  "Every call that is not read-only is screened before it runs, unless it only writes inside",
  "the working directory or another trusted directory.",
  "The screener sees your commands, not their output. Write a network destination (URL, host, port)",
  "literally in the command rather than computing it from a file or command output;",
  "a destination the screener cannot see is judged unknown and external.",
  "A screened-out call comes back with the reason it was refused;",
  "treat that as a decision and find another approach rather than retrying it verbatim.",
].join("\n");

function shellUsageHint(shellTool: string): string {
  if (shellTool === "powershell") {
    return "read files with Get-Content, search with Select-String and Get-ChildItem, and change files with here-strings or short scripts";
  }
  return "read files with cat, head, or sed -n, search with grep and find, and change files with sed, heredocs, or short scripts";
}

// Pi's system prompt carries no OS information, so name the userland the shell
// commands run against; the model derives the dialect differences from it.
// Reports the pi host: a shell routed elsewhere (container, micro-VM) is not detected.
function shellUserland(): string | undefined {
  switch (process.platform) {
    case "darwin":
      return "macOS, BSD userland";
    case "linux":
      return "Linux, GNU coreutils";
    case "win32":
      return "Git Bash on Windows";
    default:
      return undefined;
  }
}

function buildShellModePrompt(mode: "write" | "auto", shellTool: string): string {
  // The powershell tool implies Windows; only the POSIX shell needs the userland label.
  const userland = shellTool === "bash" ? shellUserland() : undefined;
  const shell = userland ? `\`${shellTool}\` tool (${userland})` : `\`${shellTool}\` tool`;

  const lines = [
    `[${mode.toUpperCase()} MODE]`,
    `Do your work through the ${shell} wherever it can accomplish the job: ${shellUsageHint(shellTool)}, rather than the dedicated read, edit, or write tools.`,
    "Fall back to a dedicated tool only when the shell genuinely cannot do the job.",
    "This overrides the general preference for dedicated file and search tools.",
  ];

  if (mode === "auto") lines.push(AUTO_MODE_GATE_PROMPT);

  return lines.join("\n");
}

function uniqueToolNames(toolNames: string[]): string[] {
  return [...new Set(toolNames)];
}

export function normalizeMode(state: ToolModeState | undefined): ToolMode {
  if (!state) return DEFAULT_MODE;

  const mode = state.mode;
  if (mode === "read" || mode === "readonly" || mode === "plan") return "read";
  if (mode === "write" || mode === "cmd") return mode;

  // "auto" before STATE_VERSION 2 meant today's ungated "write".
  if (mode === "auto") return (state.version ?? 1) >= 2 ? "auto" : "write";

  return DEFAULT_MODE;
}

function parseMode(value: string | undefined): ToolMode | undefined {
  const mode = value?.trim().toLowerCase();
  return MODE_ORDER.find((candidate) => candidate === mode);
}

/** Modes that replace the working tool set with a fixed one. */
function hasFixedTools(mode: ToolMode): boolean {
  return mode === "read" || mode === "cmd";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function modeStatus(mode: ToolMode, ctx: ExtensionContext): string {
  switch (mode) {
    case "read":
      return "\x1b[38;5;71m● read\x1b[0m";
    case "write":
      return "\x1b[38;5;117m● write\x1b[0m";
    case "auto":
      return ctx.ui.theme.fg("warning", "● auto");
    case "cmd":
      return "\x1b[38;5;176m● cmd\x1b[0m";
  }
}

export default function toolModeCycle(pi: ExtensionAPI) {
  let currentMode: ToolMode = DEFAULT_MODE;
  let autoTools: string[] | undefined;
  let transition: Promise<unknown> = Promise.resolve();
  // A worker started by cmd mode must not command workers of its own.
  const userRequests = isWorkerProcess() ? receiveUserRequests(pi) : undefined;
  const cmd: CmdMode | undefined = userRequests ? undefined : createCmdMode(pi);
  const gate: AutoModeGate = createAutoModeGate(pi, userRequests);

  function getFallbackAutoTools(): string[] {
    return uniqueToolNames(DEFAULT_AUTO_TOOLS);
  }

  function activeShellTool(): string | undefined {
    const active = new Set(pi.getActiveTools());
    return SHELL_TOOLS.find((tool) => active.has(tool));
  }

  function setStatus(ctx: ExtensionContext) {
    const worker = cmd?.workerModel();
    ctx.ui.setStatus("tool-mode", modeStatus(currentMode, ctx));
    ctx.ui.setStatus(WORKER_MODEL_STATUS, worker?.id);
  }

  function persistState() {
    pi.appendEntry<ToolModeState>("tool-mode", {
      version: STATE_VERSION,
      mode: currentMode,
      autoTools,
      returnTo: cmd?.returnTo(),
    });
  }

  /** Remembers the working tool set, which the fixed-tool modes hide. */
  function rememberWorkingTools() {
    if (!hasFixedTools(currentMode)) autoTools = uniqueToolNames(pi.getActiveTools());
  }

  function warn(message: string, ctx: ExtensionContext) {
    if (ctx.hasUI) ctx.ui.notify(message, "warning");
    else console.error(message);
  }

  /** Runs mode changes one after another, since entering or leaving cmd mode takes time. */
  function serialize<T>(change: () => Promise<T>): Promise<T> {
    const result = transition.then(change);
    transition = result.catch(() => {});
    return result;
  }

  async function enterCmd(ctx: ExtensionContext, options?: EnterOptions): Promise<boolean> {
    try {
      if (!cmd) throw new Error("a cmd-mode worker cannot start workers.");
      await cmd.enter(ctx, options);
      return true;
    } catch (error) {
      warn(`cmd mode is unavailable: ${errorMessage(error)}`, ctx);
      return false;
    }
  }

  async function leaveCmd(ctx: ExtensionContext) {
    try {
      await cmd?.leave(ctx);
    } catch (error) {
      warn(`Left cmd mode with a problem: ${errorMessage(error)}`, ctx);
    }
  }

  async function stopWorker(ctx: ExtensionContext) {
    try {
      await cmd?.stopWorker();
    } catch (error) {
      warn(errorMessage(error), ctx);
    }
  }

  function applyModeTools(mode: ToolMode) {
    if (mode === "read") {
      pi.setActiveTools(READ_TOOLS);
      return;
    }
    if (mode === "cmd") {
      pi.setActiveTools([...COMMANDER_TOOLS, COMMANDER_SHELL]);
      return;
    }

    pi.setActiveTools(uniqueToolNames(autoTools?.length ? autoTools : getFallbackAutoTools()));
  }

  /** Returns `false`, keeping the current mode, when cmd mode is unavailable. */
  async function changeMode(mode: ToolMode, ctx: ExtensionContext): Promise<boolean> {
    if (mode === "cmd" && currentMode !== "cmd") {
      if (!(await enterCmd(ctx))) return false;
    } else if (mode !== "cmd" && currentMode === "cmd") {
      await leaveCmd(ctx);
    }

    if (hasFixedTools(mode)) rememberWorkingTools();
    if (!autoTools || autoTools.length === 0) autoTools = getFallbackAutoTools();

    currentMode = mode;
    applyModeTools(mode);
    setStatus(ctx);
    persistState();
    ctx.ui.notify(`Switched to ${mode} mode`, "info");
    return true;
  }

  async function setMode(mode: ToolMode, ctx: ExtensionContext) {
    await serialize(() => changeMode(mode, ctx));
  }

  async function cycleMode(ctx: ExtensionContext) {
    await serialize(async () => {
      const index = MODE_ORDER.indexOf(currentMode);
      const modeAfter = (steps: number) => MODE_ORDER[(index + steps) % MODE_ORDER.length] ?? DEFAULT_MODE;
      // Skip an unavailable mode, or the cycle could never get past it.
      if (!(await changeMode(modeAfter(1), ctx))) await changeMode(modeAfter(2), ctx);
    });
  }

  function savedModeState(ctx: ExtensionContext): ToolModeState | undefined {
    let savedState: ToolModeState | undefined;
    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type === "custom" && entry.customType === "tool-mode") {
        savedState = entry.data as ToolModeState | undefined;
      }
    }
    return savedState;
  }

  /** Moves the models and the worker along with a restored mode. Returns the mode that took effect. */
  async function restoreCmd(mode: ToolMode, ctx: ExtensionContext, options: EnterOptions): Promise<ToolMode> {
    if (currentMode === "cmd") {
      if (mode !== "cmd") {
        await leaveCmd(ctx);
        return mode;
      }
      cmd?.expireApproval();
      await stopWorker(ctx);
      return mode;
    }
    if (mode !== "cmd" || (await enterCmd(ctx, options))) return mode;
    // The commander changes nothing itself, so read mode is the closest one that always works.
    return "read";
  }

  async function restoreFromBranch(ctx: ExtensionContext, sessionStarted: boolean) {
    // An explicit --tool-mode is a per-run instruction, so it outranks whatever
    // the session last persisted. Non-interactive callers rely on this to pin a
    // mode they can actually complete in.
    const requestedMode = parseMode(pi.getFlag("tool-mode") as string | undefined);
    const savedState = requestedMode ? undefined : savedModeState(ctx);
    const leavesFixedTools = hasFixedTools(currentMode);
    rememberWorkingTools();

    const mode = await restoreCmd(requestedMode ?? normalizeMode(savedState), ctx, {
      returnTo: savedState?.returnTo,
      // A started session comes back with the model it was using.
      keepModel: sessionStarted && savedState !== undefined,
    });
    if (savedState) {
      autoTools = savedState.autoTools?.length ? uniqueToolNames(savedState.autoTools) : undefined;
    }

    currentMode = mode;
    if (requestedMode || savedState || leavesFixedTools) applyModeTools(mode);
    setStatus(ctx);
  }

  pi.registerFlag("tool-mode", {
    description: "Start in a tool mode: auto (screened), write (unscreened), read, or cmd (plan here, change in a worker)",
    type: "string",
    default: "",
  });

  pi.registerCommand("mode", {
    description: `Set tool mode: /mode ${MODE_USAGE}`,
    handler: async (args, ctx) => {
      if ((args ?? "").trim() === "") {
        ctx.ui.notify(`Current mode: ${currentMode}`, "info");
        return;
      }
      const mode = parseMode(args);
      if (!mode) {
        ctx.ui.notify(`Usage: /mode ${MODE_USAGE}`, "warning");
        return;
      }
      await setMode(mode, ctx);
    },
  });

  pi.registerCommand("read", {
    description: "Switch to read mode",
    handler: async (_args, ctx) => setMode("read", ctx),
  });

  pi.registerCommand("write", {
    description: "Switch to write mode (no screening)",
    handler: async (_args, ctx) => setMode("write", ctx),
  });

  pi.registerCommand("auto", {
    description: "Switch to auto mode (screened)",
    handler: async (_args, ctx) => setMode("auto", ctx),
  });

  pi.registerCommand("cmd", {
    description: "Switch to cmd mode (plan here, change in a worker)",
    handler: async (_args, ctx) => setMode("cmd", ctx),
  });

  if (cmd) {
    pi.registerCommand("cmd-models", {
      description: "Choose the planning and worker models for cmd mode",
      handler: async (_args, ctx) => {
        if (ctx.mode !== "tui") {
          warn("/cmd-models needs the interactive terminal UI.", ctx);
          return;
        }
        try {
          // Loaded on use: the picker needs pi's UI packages, which this module does without.
          const { pickRoleModel } = await import("./cmd-mode/model-picker.ts");
          await chooseRoleModels(ctx, {
            load: () => cmd.config(),
            pick: pickRoleModel,
            apply: async (role, model) => {
              await serialize(() => cmd.setRoleModel(role, model, ctx));
              setStatus(ctx);
            },
          });
        } catch (error) {
          warn(`Could not change the cmd mode models: ${errorMessage(error)}`, ctx);
        }
      },
    });
  }

  pi.registerCommand("automode", {
    description: "Inspect the auto-mode screener",
    handler: async (args, ctx) => {
      if ((args ?? "").trim() !== "") {
        ctx.ui.notify("Usage: /automode — the screener is always the session's model", "warning");
        return;
      }

      ctx.ui.notify(gate.describeConfig(ctx), "info");
    },
  });

  pi.registerShortcut("shift+tab", {
    description: "Cycle tool mode (auto → write → read → cmd)",
    handler: async (ctx) => cycleMode(ctx),
  });

  function modePrompts(): string[] {
    if (currentMode === "read") return [READ_MODE_PROMPT];
    if (currentMode === "cmd") return [COMMANDER_PROMPT];

    const shellTool = activeShellTool();
    return [
      ...(shellTool ? [buildShellModePrompt(currentMode, shellTool)] : []),
      ...(userRequests ? [WORKER_PROMPT] : []),
    ];
  }

  pi.on("before_agent_start", async (event) => {
    if (event.messageType === "user") cmd?.expireApproval();

    const prompts = modePrompts();
    if (prompts.length === 0) return;
    return { systemPrompt: [event.systemPrompt, ...prompts].join("\n\n") };
  });

  pi.on("agent_settled", async (_event, ctx) => stopWorker(ctx));
  pi.on("session_shutdown", async (_event, ctx) => stopWorker(ctx));

  pi.on("context", async (event) => {
    return {
      messages: event.messages.filter((message) => {
        const candidate = message as { customType?: string };
        return candidate.customType !== "tool-mode-context";
      }),
    };
  });

  pi.on("tool_call", async (event, ctx) => {
    if (currentMode === "read") {
      if (READ_TOOLS.includes(event.toolName)) return;

      return {
        block: true,
        reason: `Read mode blocks ${event.toolName}. Switch to write or auto mode to make changes.`,
      };
    }

    if (currentMode === "cmd") {
      if (COMMANDER_TOOLS.includes(event.toolName)) return;
      const command = event.toolName === COMMANDER_SHELL ? (event.input as { command?: unknown }).command : undefined;
      if (typeof command === "string" && (await gate.isReadOnlyShell(command, ctx))) return;

      return {
        block: true,
        reason: command === undefined
          ? `Cmd mode blocks ${event.toolName}. Dispatch changes to the worker with cmd_dispatch.`
          : "Cmd mode runs only shell commands it can confirm to be read-only. Use a simpler read-only command, or dispatch the work with cmd_dispatch.",
      };
    }

    if (currentMode !== "auto") return;

    const decision = await gate.evaluate(
      { toolName: event.toolName, input: event.input as Record<string, unknown> },
      ctx,
    );

    if (ctx.signal?.aborted) return { block: true, reason: "Auto mode cancelled" };
    if (decision.outcome === "allow") return;

    if (!ctx.hasUI) {
      return {
        block: true,
        reason: `Auto mode needs user confirmation, but no interactive UI is available — ${decision.rule}: ${decision.rationale}`,
      };
    }

    const prompt = formatApprovalPrompt(
      decision,
      event.toolName,
      event.input as Record<string, unknown>,
    );
    const approved = await requestApproval(ctx, prompt);

    if (approved) return;

    return {
      block: true,
      reason: `You declined this call — ${decision.rule}: ${decision.rationale}`,
    };
  });

  pi.on("user_bash", () => {
    if (currentMode !== "read") return;

    return {
      result: {
        output: "Read mode blocks user bash commands. Switch to write or auto mode first.",
        exitCode: 1,
        cancelled: false,
        truncated: false,
      },
    };
  });

  pi.on("session_start", async (_event, ctx) => {
    await serialize(() => restoreFromBranch(ctx, true));
    await gate.captureBoundary(ctx);
  });

  pi.on("session_tree", async (_event, ctx) => {
    await serialize(() => restoreFromBranch(ctx, false));
    await gate.captureBoundary(ctx);
  });
}
