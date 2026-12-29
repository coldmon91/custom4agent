import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { WorkerRunError, WorkerSession } from "../../extensions/cmd-mode/worker-session.ts";
import { FAKE_WORKER } from "./helpers.ts";

const IDLE_MS = 10_000;

function startWorker(t: TestContext, { idleMs = IDLE_MS, env = {} as Record<string, string> } = {}) {
  const session = new WorkerSession(
    { command: process.execPath, args: [FAKE_WORKER], cwd: process.cwd(), env: { ...process.env, ...env } },
    idleMs,
  );
  t.after(() => session.stop());
  return session;
}

const task = (prompt: string) => ({ prompt, userRequests: ["fix it"] });
const noUi = {} as never;

async function runError(run: Promise<unknown>): Promise<WorkerRunError> {
  const error = await run.then(() => undefined, (reason: unknown) => reason);
  assert.ok(error instanceof WorkerRunError, `expected a WorkerRunError, got ${error}`);
  return error;
}

test("a worker reports each order separately and remembers the previous one", async (t) => {
  const session = startWorker(t);
  const progress: number[] = [];
  const first = await session.run(task("go"), { ui: noUi, onProgress: (report) => progress.push(report.activity.length) });
  assert.equal(first.text, 'order 1 for ["fix it"]');
  assert.deepEqual(first.activity, ["bash echo [31mhi"]);
  assert.equal(first.usage.cost.total, 0.5);
  assert.deepEqual(progress, [1, 1]);

  const second = await session.run(task("again"), { ui: noUi });
  assert.equal(second.text, 'order 2 for ["fix it"]');
  assert.equal(second.turns, 1);
});

test("the worker's dialog is answered by the user, outside the idle limit", async (t) => {
  const session = startWorker(t, { idleMs: 1_000 });
  const titles: string[] = [];
  const select = async (title: string, options: string[]) => {
    titles.push(title);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    return options[1];
  };
  const report = await session.run(task("DIALOG"), { ui: { select } as never });
  assert.equal(report.text, "dialog: 승인");
  assert.deepEqual(titles, ["[Worker] 승인 필요"]);
});

test("a dialog that cannot be shown is declined", async (t) => {
  const report = await startWorker(t).run(task("DIALOG"), { ui: noUi });
  assert.equal(report.text, "dialog: cancelled");
});

test("a provider failure is part of the report, not a lost worker", async (t) => {
  const session = startWorker(t);
  assert.equal((await session.run(task("PROVIDER_ERROR"), { ui: noUi })).error, "overloaded");
  assert.ok(session.running);
});

test("a silent worker times out and keeps what it had done", async (t) => {
  const error = await runError(startWorker(t, { idleMs: 1_000 }).run(task("SILENT"), { ui: noUi }));
  assert.match(error.message, /sent nothing for 1 seconds/);
  assert.equal(error.report.activity.length, 1);
});

test("a crash reports the exit code and stderr", async (t) => {
  const error = await runError(startWorker(t).run(task("CRASH"), { ui: noUi }));
  assert.match(error.message, /exited \(code 3\)[\s\S]*boom/);
});

test("a missing executable is reported", async () => {
  const session = new WorkerSession({ command: "no-such-pi", args: [], cwd: process.cwd(), env: process.env }, IDLE_MS);
  assert.match((await runError(session.run(task("go"), { ui: noUi }))).message, /could not start/);
  await session.stop();
});

test("a worker without the screening extension gets no order", async (t) => {
  const session = startWorker(t, { env: { FAKE_WITHOUT_EXTENSION: "1" } });
  assert.match((await runError(session.run(task("go"), { ui: noUi }))).message, /without the tool-mode extension/);
});

test("cancelling ends the run and stopping ends the process", async (t) => {
  const session = startWorker(t);
  const controller = new AbortController();
  const run = runError(session.run(task("SILENT"), {
    ui: noUi,
    signal: controller.signal,
    onProgress: () => controller.abort(),
  }));
  assert.match((await run).message, /cancelled/);
  await session.stop();
  assert.equal(session.running, false);
});

test("a worker that ignores shutdown is killed", async (t) => {
  const session = startWorker(t);
  const controller = new AbortController();
  const error = await runError(session.run(task("STUBBORN"), {
    ui: noUi,
    signal: controller.signal,
    onProgress: (report) => {
      if (report.activity.length === 2) controller.abort();
    },
  }));
  const pid = Number(error.report.activity[1].split(" ")[1]);
  assert.doesNotThrow(() => process.kill(pid, 0), "the worker should still be alive before it is stopped");
  await session.stop();
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});
