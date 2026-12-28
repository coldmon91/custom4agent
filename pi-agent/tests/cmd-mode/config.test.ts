import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConfigStore } from "../../extensions/cmd-mode/config-store.ts";
import { parseCmdModeConfig } from "../../extensions/cmd-mode/config.ts";

const valid = {
  commander: { model: "a/big", thinking: "high" },
  worker: { model: "together/org/small", thinking: "off" },
  workerIdleTimeoutMinutes: 2,
};

test("the shipped config is valid", () => {
  const shipped = new URL("../../extensions/cmd-mode/config.json", import.meta.url);
  assert.doesNotThrow(() => parseCmdModeConfig(readFileSync(shipped, "utf8")));
});

test("model ids keep their slashes and minutes become milliseconds", () => {
  assert.deepEqual(parseCmdModeConfig(JSON.stringify(valid)), {
    commander: { provider: "a", id: "big", thinking: "high" },
    worker: { provider: "together", id: "org/small", thinking: "off" },
    workerIdleTimeoutMs: 120_000,
  });
});

test("a broken config names the field at fault", () => {
  const cases: Array<[unknown, RegExp]> = [
    [{ ...valid, commander: undefined }, /commander must be an object/],
    [{ ...valid, worker: { model: "small", thinking: "off" } }, /worker\.model/],
    [{ ...valid, worker: { model: "a/b", thinking: "huge" } }, /worker\.thinking/],
    [{ ...valid, workerIdleTimeoutMinutes: 0 }, /workerIdleTimeoutMinutes/],
  ];
  for (const [config, expected] of cases) assert.throws(() => parseCmdModeConfig(JSON.stringify(config)), expected);
  assert.throws(() => parseCmdModeConfig("{"), /config file is not valid JSON/);
  assert.throws(() => parseCmdModeConfig(JSON.stringify(valid), "[]"), /local config file must be an object/);
});

test("a saved choice overrides one role and leaves the defaults file alone", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "cmd-config-"));
  t.after(() => rmSync(directory, { recursive: true }));
  const defaults = JSON.stringify(valid);
  writeFileSync(join(directory, "config.json"), defaults);
  const store = createConfigStore(directory);
  const { commander } = store.load();

  store.saveRole("worker", { provider: "p", id: "org/new", thinking: "max" });
  assert.deepEqual(store.load().worker, { provider: "p", id: "org/new", thinking: "max" });
  assert.deepEqual(store.load().commander, commander);

  store.saveRole("commander", { provider: "p", id: "plan", thinking: "low" });
  assert.equal(store.load().worker.id, "org/new");
  assert.equal(readFileSync(join(directory, "config.json"), "utf8"), defaults);
  assert.deepEqual(readdirSync(directory).sort(), ["config.json", "config.local.json"]);
});

test("a choices file that cannot be read is reported, not overwritten", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "cmd-config-"));
  t.after(() => rmSync(directory, { recursive: true }));
  writeFileSync(join(directory, "config.json"), JSON.stringify(valid));
  writeFileSync(join(directory, "config.local.json"), "{ broken");
  const store = createConfigStore(directory);
  assert.throws(() => store.saveRole("worker", { provider: "p", id: "m", thinking: "low" }), /local config file is not valid JSON/);
  assert.equal(readFileSync(join(directory, "config.local.json"), "utf8"), "{ broken");
});
