import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SELECTOR_LOG_FILE, withSelectorDiagnostics, writeSelectorDiagnostic } from "../src/diagnostics.ts";

async function createTempDir(t: { after: (callback: () => Promise<void>) => void }): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pi-model-selector-test-"));
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  return dir;
}

async function readEntries(dir: string): Promise<Array<Record<string, unknown>>> {
  const content = await readFile(join(dir, SELECTOR_LOG_FILE), "utf8");
  return content.trim().split("\n").map((line) => JSON.parse(line));
}

test("a successful handler returns its result and writes no log", async (t) => {
  const dir = await createTempDir(t);

  assert.equal(await withSelectorDiagnostics(dir, async () => 42), 42);
  await assert.rejects(stat(join(dir, SELECTOR_LOG_FILE)), { code: "ENOENT" });
});

test("logs the error with a stack and rethrows it", async (t) => {
  const dir = await createTempDir(t);
  const failure = new Error("model registry failed");

  await assert.rejects(withSelectorDiagnostics(dir, async () => { throw failure; }), (error) => error === failure);
  const entries = await readEntries(dir);
  const loggedError = entries[0].error as Record<string, string>;

  assert.deepEqual(entries.map((entry) => entry.event), ["handler failed"]);
  assert.ok(entries.every((entry) => typeof entry.timestamp === "string"));
  assert.deepEqual({ name: loggedError.name, message: loggedError.message }, {
    name: "Error", message: "model registry failed",
  });
  assert.match(loggedError.stack, /model registry failed/);
});

test("creates a missing log directory with owner-only permissions", async (t) => {
  const logDir = join(await createTempDir(t), "log");

  await writeSelectorDiagnostic(logDir, "settings persistence failed", new Error("locked"));

  assert.equal((await stat(logDir)).mode & 0o777, 0o700);
  assert.equal((await stat(join(logDir, SELECTOR_LOG_FILE))).mode & 0o777, 0o600);
});

test("records a non-Error failure detail as a message", async (t) => {
  const dir = await createTempDir(t);
  await writeSelectorDiagnostic(dir, "no API key", "provider/model");

  assert.deepEqual((await readEntries(dir))[0].error, { message: "provider/model" });
});

test("a log write failure does not hide the handler's original error", async (t) => {
  const dir = await createTempDir(t);
  const invalidDir = join(dir, "not-a-directory");
  await writeFile(invalidDir, "");
  const originalConsoleError = console.error;
  const failures: unknown[][] = [];
  console.error = (...args: unknown[]) => { failures.push(args); };
  t.after(async () => { console.error = originalConsoleError; });

  const failure = new Error("original failure");
  await assert.rejects(withSelectorDiagnostics(invalidDir, async () => { throw failure; }), (error) => error === failure);
  assert.equal(failures.length, 1);
});
