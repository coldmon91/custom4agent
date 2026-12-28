/** Runs work orders on one worker process and relays its dialogs. */

import type { WorkerLaunch } from "./worker-launch.ts";
import { answerDialog, cancelledReply, type DialogUI, isDialogRequest } from "./worker-dialogs.ts";
import { type RpcRecord, WorkerProcess } from "./worker-process.ts";
import { type WorkerReport, WorkerReportBuilder } from "./worker-report.ts";
import { userRequestsPrompt } from "./delegation.ts";

export interface WorkerTask {
  prompt: string;
  /** The user's own words, for the worker's screener. */
  userRequests: readonly string[];
}

export interface RunOptions {
  ui: DialogUI;
  signal?: AbortSignal;
  onProgress?: (report: WorkerReport) => void;
}

/** The run ended before the worker settled. Carries what it had done, since files may have changed. */
export class WorkerRunError extends Error {
  readonly report: WorkerReport;

  constructor(message: string, report: WorkerReport) {
    super(message);
    this.report = report;
  }
}

class ActiveRun {
  readonly report = new WorkerReportBuilder();
  readonly options: RunOptions;
  readonly settled = Promise.withResolvers<void>();
  /** Rejects when the run cannot continue. */
  readonly failure = Promise.withResolvers<never>();
  /** Closes open dialogs when the run ends. */
  readonly #dialogs = new AbortController();
  readonly #idleTimeoutMs: number;
  #openDialogs = 0;
  #idleTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: RunOptions, idleTimeoutMs: number) {
    this.options = options;
    this.#idleTimeoutMs = idleTimeoutMs;
    this.touch();
  }

  /** Restarts the idle countdown. Waiting for the user does not count as idle. */
  touch(): void {
    clearTimeout(this.#idleTimer);
    if (this.#openDialogs > 0 || this.#dialogs.signal.aborted) return;
    this.#idleTimer = setTimeout(
      () => this.failure.reject(new Error(`The worker sent nothing for ${Math.round(this.#idleTimeoutMs / 1000)} seconds.`)),
      this.#idleTimeoutMs,
    );
  }

  async answer(request: RpcRecord): Promise<RpcRecord> {
    this.#openDialogs++;
    this.touch();
    try {
      return await answerDialog(request, this.options.ui, this.#dialogs.signal);
    } catch {
      return cancelledReply(request);
    } finally {
      this.#openDialogs--;
      this.touch();
    }
  }

  end(): void {
    this.#dialogs.abort();
    clearTimeout(this.#idleTimer);
  }
}

export class WorkerSession {
  readonly #process: WorkerProcess;
  readonly #idleTimeoutMs: number;
  readonly #replies = new Map<string, PromiseWithResolvers<RpcRecord>>();
  #nextRequestId = 1;
  #run: ActiveRun | undefined;

  constructor(launch: WorkerLaunch, idleTimeoutMs: number) {
    this.#idleTimeoutMs = idleTimeoutMs;
    this.#process = new WorkerProcess(
      launch,
      (record) => this.#receive(record),
      (error) => this.#run?.failure.reject(error),
    );
  }

  get running(): boolean {
    return this.#process.running;
  }

  stop(): Promise<void> {
    this.#run?.failure.reject(new Error("The worker was stopped."));
    return this.#process.stop();
  }

  /** Resolves when the worker settles. After a rejection the session must be stopped. */
  async run(task: WorkerTask, options: RunOptions): Promise<WorkerReport> {
    if (this.#run) throw new Error("The worker is already running an order.");
    const run = new ActiveRun(options, this.#idleTimeoutMs);
    this.#run = run;
    const cancel = () => run.failure.reject(new Error("The order was cancelled."));
    options.signal?.addEventListener("abort", cancel, { once: true });
    if (options.signal?.aborted) cancel();

    try {
      await Promise.race([run.failure.promise, this.#perform(task, run)]);
      return run.report.snapshot();
    } catch (error) {
      throw new WorkerRunError(error instanceof Error ? error.message : String(error), run.report.snapshot());
    } finally {
      options.signal?.removeEventListener("abort", cancel);
      run.end();
      this.#run = undefined;
      this.#replies.clear();
    }
  }

  async #perform(task: WorkerTask, run: ActiveRun): Promise<void> {
    // Anything but "handled" means the worker is running without this extension,
    // and so without the screener that is supposed to hold it back.
    if ((await this.#prompt(userRequestsPrompt(task.userRequests))) !== "handled") {
      throw new Error("The worker started without the tool-mode extension.");
    }
    if ((await this.#prompt(task.prompt)) !== "started") {
      throw new Error("The worker did not accept the order.");
    }
    await run.settled.promise;
  }

  async #prompt(message: string): Promise<unknown> {
    const id = `cmd-${this.#nextRequestId++}`;
    const reply = Promise.withResolvers<RpcRecord>();
    this.#replies.set(id, reply);
    this.#process.send({ id, type: "prompt", message });
    const response = await reply.promise;
    if (response.success !== true) throw new Error(`The worker refused the order: ${String(response.error)}`);
    return (response.data as { disposition?: unknown } | undefined)?.disposition;
  }

  #receive(record: RpcRecord): void {
    const run = this.#run;
    if (isDialogRequest(record)) {
      void this.#relayDialog(record, run);
      return;
    }
    run?.touch();
    if (record.type === "response" && typeof record.id === "string") {
      this.#replies.get(record.id)?.resolve(record);
      this.#replies.delete(record.id);
      return;
    }
    if (!run) return;
    if (record.type === "agent_settled") run.settled.resolve();
    else if (run.report.observe(record)) run.options.onProgress?.(run.report.snapshot());
  }

  async #relayDialog(request: RpcRecord, run: ActiveRun | undefined): Promise<void> {
    const reply = run ? await run.answer(request) : cancelledReply(request);
    try {
      this.#process.send(reply);
    } catch {
      // The worker exited while the dialog was open; its exit already failed the run.
    }
  }
}
