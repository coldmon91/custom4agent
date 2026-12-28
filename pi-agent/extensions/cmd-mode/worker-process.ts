/** Owns one worker child process: JSONL over stdio, and a shutdown that is verified. */

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { WorkerLaunch } from "./worker-launch.ts";

export type RpcRecord = Record<string, unknown> & { type?: string };

const ORDERLY_EXIT_MS = 5_000;
const FORCED_EXIT_MS = 5_000;
const PIPE_DRAIN_MS = 500;
const STDERR_TAIL_CHARS = 2_000;

export class WorkerProcess {
  readonly #child: ChildProcessWithoutNullStreams;
  readonly #exited: Promise<void>;
  #exitReason: string | undefined;
  #stderr = "";
  #stopping: Promise<void> | undefined;

  constructor(launch: WorkerLaunch, onRecord: (record: RpcRecord) => void, onExit: (error: Error) => void) {
    this.#child = spawn(launch.command, launch.args, {
      cwd: launch.cwd,
      env: launch.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    this.#exited = new Promise((resolve) => {
      const finish = (reason: string) => {
        resolve();
        if (this.#exitReason !== undefined) return;
        this.#exitReason = reason;
        onExit(this.#exitError());
      };
      this.#child.once("error", (error) => {
        // Also raised when a live process could not be signalled; that one has not exited.
        if (this.#child.pid === undefined) finish(`could not start: ${error.message}`);
      });
      this.#child.once("exit", (code, signal) => {
        const reason = `exited (${signal ?? `code ${code}`})`;
        // Wait for the pipes to drain, but not forever: a leftover grandchild can hold them open.
        const drain = setTimeout(finish, PIPE_DRAIN_MS, reason);
        this.#child.once("close", () => {
          clearTimeout(drain);
          finish(reason);
        });
      });
    });

    // A write racing the exit fails here; the close handler reports the cause.
    this.#child.stdin.on("error", () => {});
    this.#child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      this.#stderr = (this.#stderr + chunk).slice(-STDERR_TAIL_CHARS);
    });
    this.#readRecords(onRecord);
  }

  get running(): boolean {
    return this.#exitReason === undefined && this.#stopping === undefined;
  }

  send(record: RpcRecord): void {
    if (this.#exitReason !== undefined) throw this.#exitError();
    this.#child.stdin.write(`${JSON.stringify(record)}\n`);
  }

  /** Resolves once the process is gone. Rejects if it survived even a forced kill. */
  stop(): Promise<void> {
    this.#stopping ??= this.#shutDown();
    return this.#stopping;
  }

  async #shutDown(): Promise<void> {
    if (this.#exitReason !== undefined) return;
    // Closing stdin makes pi end its running shell commands before it exits.
    this.send({ type: "abort" });
    this.#child.stdin.end();
    if (await this.#exitsWithin(ORDERLY_EXIT_MS)) return;

    this.#killTree();
    if (await this.#exitsWithin(FORCED_EXIT_MS)) return;
    throw new Error(`Worker process ${this.#child.pid} is still running; end it manually.`);
  }

  #killTree(): void {
    const { pid } = this.#child;
    if (process.platform === "win32" && pid !== undefined) {
      spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
        .once("error", () => this.#child.kill("SIGKILL"));
      return;
    }
    this.#child.kill("SIGKILL");
  }

  async #exitsWithin(ms: number): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    });
    try {
      return await Promise.race([this.#exited.then(() => true), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  #exitError(): Error {
    const stderr = this.#stderr.trim();
    return new Error(`Worker process ${this.#exitReason}.${stderr ? `\n${stderr}` : ""}`);
  }

  /** Splits on LF only: readline would also split on U+2028, which is valid inside JSON strings. */
  #readRecords(onRecord: (record: RpcRecord) => void): void {
    const decoder = new StringDecoder("utf8");
    let partial: string[] = [];
    this.#child.stdout.on("data", (chunk: Buffer) => {
      const lines = decoder.write(chunk).split("\n");
      for (let index = 0; index < lines.length - 1; index++) {
        const line = partial.join("") + lines[index];
        partial = [];
        const record = parseRecord(line);
        if (record) onRecord(record);
      }
      partial.push(lines[lines.length - 1]);
    });
  }
}

function parseRecord(line: string): RpcRecord | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    return parsed !== null && typeof parsed === "object" ? (parsed as RpcRecord) : undefined;
  } catch {
    return undefined;
  }
}
