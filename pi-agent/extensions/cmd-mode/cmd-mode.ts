/**
 * State of the commander side: models, plan approval, and the live worker.
 *
 * Like the auto-mode gate, this does not decide when the mode is on.
 * `tool-mode-cycle` owns the mode and calls in here on every transition.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { currentSelection, requireAvailable, selectModel } from "./commander-model.ts";
import type { CmdModeConfig, Role, RoleModel } from "./config.ts";
import { type CmdModeConfigStore, createConfigStore } from "./config-store.ts";
import { collectUserRequests } from "./delegation.ts";
import { registerCommanderTools } from "./tools.ts";
import { lastConversation, startConversation, type WorkerConversation } from "./worker-history.ts";
import { workerLaunch } from "./worker-launch.ts";
import { WorkerRunError, WorkerSession } from "./worker-session.ts";

export interface EnterOptions {
  /** Selection to go back to on leaving. Defaults to the current one. */
  returnTo?: RoleModel;
  /** Leaves the model alone, for a resumed session that already restored it. */
  keepModel?: boolean;
}

export interface CmdMode {
  /** Throws, changing nothing, when the mode cannot work in this session. */
  enter(ctx: ExtensionContext, options?: EnterOptions): Promise<void>;
  leave(ctx: ExtensionContext): Promise<void>;
  /** A new user request must not run on the approval of an earlier one. */
  expireApproval(): void;
  /** Rejects if the worker process could not be ended. */
  stopWorker(): Promise<void>;
  returnTo(): RoleModel | undefined;
  /** The saved models, whether or not the mode is on. */
  config(): CmdModeConfig;
  /** The worker's model while the mode is on. */
  workerModel(): RoleModel | undefined;
  /** Saves a role's model. The commander switches at once; the worker from the next new one on. */
  setRoleModel(role: Role, model: RoleModel, ctx: ExtensionContext): Promise<void>;
}

interface ActiveState {
  config: CmdModeConfig;
  returnTo: RoleModel | undefined;
  planApproved: boolean;
}

export function createCmdMode(pi: ExtensionAPI, store: CmdModeConfigStore = createConfigStore()): CmdMode {
  let active: ActiveState | undefined;
  let worker: WorkerSession | undefined;

  function requireActive(): ActiveState {
    if (!active) throw new Error("cmd mode is off; this tool works only in cmd mode.");
    return active;
  }

  /** The worker stays registered until it is gone, so nobody reopens a conversation it may still write to. */
  async function endWorker(session: WorkerSession): Promise<void> {
    try {
      await session.stop();
    } finally {
      if (worker === session) worker = undefined;
    }
  }

  async function stopWorker(): Promise<void> {
    if (worker) await endWorker(worker);
  }

  async function launchWorker(
    ctx: ExtensionContext,
    openConversation: () => WorkerConversation,
    signal: AbortSignal | undefined,
  ): Promise<WorkerSession> {
    await stopWorker();
    signal?.throwIfAborted();
    const { config } = requireActive();
    const launch = workerLaunch(config.worker, openConversation(), ctx.cwd, ctx.isProjectTrusted());
    worker = new WorkerSession(launch, config.workerIdleTimeoutMs);
    return worker;
  }

  registerCommanderTools(pi, {
    assertActive: requireActive,
    isPlanApproved: () => requireActive().planApproved,
    setPlanApproved: (approved) => {
      requireActive().planApproved = approved;
    },

    async runOrder(prompt, choice, ctx, options) {
      const { config } = requireActive();
      let session: WorkerSession;
      if (choice === "continue") {
        const conversation = lastConversation(ctx, config.worker);
        session = worker?.running ? worker : await launchWorker(ctx, () => conversation, options.signal);
      } else {
        session = await launchWorker(ctx, () => startConversation(pi, ctx, config.worker), options.signal);
      }

      try {
        return await session.run({ prompt, userRequests: collectUserRequests(ctx) }, options);
      } catch (error) {
        try {
          await endWorker(session);
        } catch (stopError) {
          if (error instanceof WorkerRunError) {
            throw new WorkerRunError(`${error.message} ${(stopError as Error).message}`, error.report);
          }
        }
        throw error;
      }
    },
  });

  return {
    async enter(ctx, options = {}) {
      if (!ctx.hasUI) throw new Error("the user has to approve plans, and this session has no interactive UI.");
      const config = store.load();
      requireAvailable(ctx, config.worker);
      requireAvailable(ctx, config.commander);
      const returnTo = options.returnTo ?? currentSelection(pi, ctx);
      if (!options.keepModel) await selectModel(pi, ctx, config.commander);
      active = { config, returnTo, planApproved: false };
    },

    async leave(ctx) {
      if (!active) return;
      const { config: { commander }, returnTo } = active;
      active = undefined;
      try {
        await stopWorker();
      } finally {
        // A model the user picked while in cmd mode stays selected.
        const onCommander = ctx.model?.provider === commander.provider && ctx.model.id === commander.id;
        if (returnTo && onCommander) await selectModel(pi, ctx, returnTo);
      }
    },

    expireApproval() {
      if (active) active.planApproved = false;
    },

    stopWorker,
    returnTo: () => active?.returnTo,
    config: () => store.load(),
    workerModel: () => active?.config.worker,

    async setRoleModel(role, model, ctx) {
      requireAvailable(ctx, model);
      store.saveRole(role, model);
      if (!active) return;
      if (role === "commander") await selectModel(pi, ctx, model);
      active.config = { ...active.config, [role]: model };
    },
  };
}
